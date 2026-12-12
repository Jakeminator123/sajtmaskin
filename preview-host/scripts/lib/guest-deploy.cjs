'use strict';

// H22: the guest-image half of `npm --prefix preview-host run deploy`.
//
// Every Fly call goes through the caller's injected `runFly`, so the whole
// flow is tested without Fly (scripts/test-guest-release.mjs). The smoke
// test's guest token is random, lives only in the throwaway machine and the
// Fly commands that need it (machine run, the /health read and the self-test
// start), and is redacted from anything printed.

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { dirtyGuestInputs, materializeGuestContext, readGuestTree } = require("./guest-fingerprint.cjs");
const { guestImageTag, isImageTag, shortGuestFingerprint } = require("../../src/guest-image.js");

const AGENT_PORT = 7070;
// Same size as a customer guest (isolation-config.js defaults).
const SMOKE_VM = ["--vm-cpu-kind", "shared", "--vm-cpus", "2", "--vm-memory", "2048"];
const HEALTH_ATTEMPTS = 10;
const HEALTH_DELAY_MS = 3_000;
// H27: the image self-test (guest/scripts/selftest.cjs) runs in the smoke
// machine after /health: the same steps the host takes for a new chat. `fly
// machine exec` gives up after about a minute, so it starts detached and the
// result file is read until it is finished. Absolute paths: the exec does not
// promise the image's PATH. The seed limit is the self-test's own default.
const SELFTEST_SCRIPT = "/opt/sajtmaskin-guest/scripts/selftest.cjs";
const SELFTEST_MAX_SEED_MS = 20_000;
const SELFTEST_POLLS = 72;
const SELFTEST_POLL_DELAY_MS = 5_000;
const SELFTEST_STEPS = ["preflight", "write", "seed", "dev-start", "first-page", "add-package", "page-after-add", "second-workspace", "cleanup"];
// The host only manages machines whose `sajtmaskin_role` is "preview-guest"
// (src/machines/project-machines.js), so it never adopts or sweeps this one.
const SMOKE_ROLE_KEY = "sajtmaskin_role";
const SMOKE_ROLE = "smoke-test";
const SMOKE_NAME_PREFIX = "smoke-";
// Ctrl-C, kill, a closed terminal and Ctrl-Break: without a handler Node dies
// at once and the machine below would be left running.
const INTERRUPT_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"];
const FIRST_GUEST_IMAGE = "--first-guest-image";
const GUEST_NO_CACHE = "--guest-no-cache";
// A staged PREVIEW_GUEST_IMAGE goes live with the next host deploy; this flag
// (only with --host-only) says that is meant: a rollback, or a staged image
// put live on purpose.
const APPLY_STAGED_GUEST_IMAGE = "--apply-staged-guest-image";
// --host-only stops when `fly secrets list` cannot say whether the secret is
// staged; this flag (only with --host-only) goes on with a warning instead.
const ALLOW_UNKNOWN_STAGED_GUEST_IMAGE = "--allow-unknown-staged-guest-image";
const GUEST_IMAGE_SECRET = "PREVIEW_GUEST_IMAGE";
const DEPLOY = "npm --prefix preview-host run deploy";
const FIRST_IMAGE_DOC = 'preview-host/guest/README.md, "Första gästbilden"';

function flyConfigValue(text, key) {
  return String(text).match(new RegExp(`^${key}\\s*=\\s*"([a-z0-9-]+)"\\s*(?:#.*)?$`, "m"))?.[1] ?? null;
}

/** Fingerprint, tag and target of the guest image for a commit. Writes nothing. */
function readGuestBuild({ sourceSha, guestDir, readGit }) {
  const tree = readGuestTree(sourceSha, { readGit, guestDir });
  const dirty = dirtyGuestInputs(tree, { readGit });
  if (dirty.length > 0) {
    throw new Error(`Guest build inputs have uncommitted changes (${dirty.slice(0, 5).join(", ")}). Commit them before deploying.`);
  }
  const flyEntry = tree.entries.find((entry) => entry.path === "fly.toml");
  const flyConfig = flyEntry ? String(readGit(["cat-file", "blob", flyEntry.hash])) : "";
  const app = flyConfigValue(flyConfig, "app");
  if (!app) throw new Error(`${guestDir}/fly.toml does not name the guest Fly app.`);
  const tag = guestImageTag(tree.fingerprint, tree.sourceSha);
  return {
    tree,
    sourceSha: tree.sourceSha,
    fingerprint: tree.fingerprint,
    shortFingerprint: shortGuestFingerprint(tree.fingerprint),
    tag,
    app,
    region: flyConfigValue(flyConfig, "primary_region") ?? "arn",
    imageRef: `registry.fly.io/${app}:${tag}`,
  };
}

/** An immutable build context: exactly the fingerprinted files at the commit. */
function materializeGuestBuild(build, { readGit }) {
  const contextDir = fs.mkdtempSync(path.join(os.tmpdir(), "preview-guest-release-"));
  try {
    materializeGuestContext(build.tree, contextDir, { readGit });
    return contextDir;
  } catch (error) {
    fs.rmSync(contextDir, { recursive: true, force: true });
    throw error;
  }
}

/** `noCache` (--guest-no-cache) rebuilds every layer instead of reusing Fly's build cache. */
function guestBuildArgs(build, { noCache = false } = {}) {
  return [
    "deploy", "--build-only", "--push", "--remote-only", "--config", "fly.toml",
    ...(noCache ? ["--no-cache"] : []),
    "--image-label", build.tag,
    "--build-arg", `GUEST_SOURCE_SHA=${build.sourceSha}`,
    "--build-arg", `GUEST_FINGERPRINT=${build.fingerprint}`,
  ];
}

function stageGuestImageArgs(hostApp, imageRef) {
  return ["secrets", "set", "--stage", "-a", hostApp, `PREVIEW_GUEST_IMAGE=${imageRef}`];
}

function rollbackCommands(hostApp, previousImageRef) {
  return [
    `fly secrets set --stage -a ${hostApp} ${GUEST_IMAGE_SECRET}=${previousImageRef ?? "<previous image>"}`,
    `${DEPLOY} -- --host-only ${APPLY_STAGED_GUEST_IMAGE}`,
  ];
}

/**
 * Whether PREVIEW_GUEST_IMAGE is staged on the host, from `fly secrets list
 * --json` (flyctl internal/command/secrets/list.go: an array of { name,
 * digest, status } with status Deployed, Staged, Partial or Unknown, and
 * without status when flyctl could not compute it). Anything this cannot
 * read, a list in another shape included, is `unknown`, never "nothing staged".
 */
function readStagedGuestImage({ fly, runFly, hostApp, cwd }) {
  const result = runFly(fly, ["secrets", "list", "-a", hostApp, "--json"], {
    cwd, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 60_000, windowsHide: true,
  }) ?? {};
  const unknown = (reason) => ({ state: "unknown", status: null, reason });
  if (result.error || result.status !== 0) {
    const lines = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    return unknown(`fly secrets list failed: ${lines.slice(-2).join(" | ") || result.error?.message || `exit ${result.status ?? "unknown"}`}`);
  }
  const text = String(result.stdout ?? "");
  let secrets = null;
  try {
    // An app without secrets: Go renders the nil list as `null`.
    secrets = text.trim() === "null" ? [] : JSON.parse(text.slice(text.indexOf("["), text.lastIndexOf("]") + 1));
  } catch {
    secrets = null;
  }
  if (!Array.isArray(secrets)) return unknown("fly secrets list --json did not print a list");
  // Another flyctl format (other keys, bare names): the secret may be in the
  // list without being found by `name`, so "absent" would be a guess.
  if (secrets.some((secret) => !secret || typeof secret !== "object" || typeof secret.name !== "string")) {
    return unknown("fly secrets list --json printed an entry without a name");
  }
  const entry = secrets.find((secret) => secret.name === GUEST_IMAGE_SECRET);
  if (!entry) return { state: "absent", status: null, reason: null };
  if (entry.status === "Deployed") return { state: "deployed", status: entry.status, reason: null };
  if (entry.status === "Staged" || entry.status === "Partial") return { state: "staged", status: entry.status, reason: null };
  return unknown(typeof entry.status === "string" ? `flyctl reports status ${entry.status}` : "flyctl reports no deployment status");
}

/**
 * Why a host deploy that should keep the guest image stopped on a staged one,
 * and the two ways on. `ordinary` is what a deploy without flags would do
 * with the guest image (decideGuestStep), so the text never offers a way
 * that stops again.
 */
function stagedGuestImageRefusal({ hostApp, guestApp, live, status, hostOnly, ordinary }) {
  const inUse = live.imageTag ? `registry.fly.io/${guestApp}:${live.imageTag}` : `<the image in use: from the last deploy output, or ${FIRST_IMAGE_DOC}>`;
  const rebuild = ordinary?.run
    ? `; or build, smoke-test and stage the image this source expects: ${DEPLOY}`
    : ordinary?.blocked && live.kind !== "unreachable"
      ? `; or build, smoke-test and stage the image this source expects: ${DEPLOY} -- ${FIRST_GUEST_IMAGE} (the first switch, ${FIRST_IMAGE_DOC})`
      : "";
  return [
    `${GUEST_IMAGE_SECRET} is staged on ${hostApp} (fly secrets list -a ${hostApp} shows ${status}), probably from an earlier deploy that stopped after staging. A staged secret goes live with the next host deploy, so this deploy would switch the guest image every new preview starts from, although ${hostOnly ? "--host-only is meant to keep the image in use" : "the guest step is skipped"}.`,
    "Choose one:",
    "  a) Keep the image in use: stage it again, then deploy the host with that value on purpose:",
    `       fly secrets set --stage -a ${hostApp} ${GUEST_IMAGE_SECRET}=${inUse}`,
    `       ${DEPLOY} -- --host-only ${APPLY_STAGED_GUEST_IMAGE}`,
    `  b) Switch on purpose: put the staged image live as it is: ${DEPLOY} -- --host-only ${APPLY_STAGED_GUEST_IMAGE}${rebuild}`,
  ];
}

/**
 * Why a --host-only deploy stopped when the staged state could not be read,
 * and the ways on. --host-only exists to keep the guest image in use; a
 * staged secret nobody could see would switch it.
 */
function unknownStagedGuestImageRefusal({ hostApp, reason }) {
  return [
    `Could not tell whether ${GUEST_IMAGE_SECRET} is staged on ${hostApp} (${reason}). A staged secret goes live with the next host deploy, so this deploy could switch the guest image every new preview starts from, although --host-only is meant to keep the image in use.`,
    "Choose one:",
    `  a) Look by hand: fly secrets list -a ${hostApp}. If ${GUEST_IMAGE_SECRET} is not marked Staged or Partial, deploy the host anyway: ${DEPLOY} -- --host-only ${ALLOW_UNKNOWN_STAGED_GUEST_IMAGE}`,
    `  b) If it is staged and that image is meant to go live: ${DEPLOY} -- --host-only ${APPLY_STAGED_GUEST_IMAGE}`,
  ];
}

/**
 * Records Ctrl-C, kill and a closed terminal while `fly secrets set --stage`
 * and the host deploy run, so the command can say what is staged instead of
 * dying silently. The Fly calls are synchronous: `settle()` gives the event
 * loop a turn after each one and returns the signal, if any.
 */
function watchInterrupts(signals = process) {
  let interrupted = null;
  const handlers = INTERRUPT_SIGNALS.map((signal) => [signal, () => { interrupted ??= signal; }]);
  for (const [signal, handler] of handlers) signals.on(signal, handler);
  return {
    async settle() {
      await new Promise((resolve) => setImmediate(resolve));
      return interrupted;
    },
    stop() {
      for (const [signal, handler] of handlers) signals.off(signal, handler);
    },
  };
}

/**
 * What the live host's /health says about the guest image in use. `known` is
 * true only when the image carries a fingerprint (a tag this command wrote).
 */
function describeLiveGuest({ health, error }) {
  const unknown = (kind, reason, imageTag = null) => ({ known: false, kind, imageTag, fingerprint: null, reason });
  if (error) return unknown("unreachable", `health request failed: ${error.message || "unknown error"}`);
  const guest = health?.guest;
  if (!guest || typeof guest !== "object") {
    return unknown("host-before-h22", "the live host does not report guest (it predates H22)");
  }
  const imageTag = isImageTag(guest.imageTag) ? guest.imageTag : null;
  if (!imageTag) return unknown("no-image", "the live host reports no guest image");
  const fingerprint = typeof guest.fingerprint === "string" && /^[a-f0-9]{12}$/.test(guest.fingerprint) ? guest.fingerprint : null;
  if (!fingerprint) return unknown("image-before-h22", `the tag ${imageTag} carries no fingerprint (built before H22)`, imageTag);
  return { known: true, kind: "fingerprinted", imageTag, fingerprint, reason: null };
}

/**
 * Whether the guest step runs. When the image in use has no known fingerprint
 * the step is `blocked` unless --first-guest-image says the switch is meant:
 * otherwise any host deploy, also an unrelated host fix, would replace the
 * image every new preview starts from.
 */
function decideGuestStep({ hostOnly, firstGuestImage = false, build, live }) {
  if (hostOnly) return { run: false, blocked: false, reason: "--host-only" };
  if (live.known && live.fingerprint === build.shortFingerprint) {
    return { run: false, blocked: false, reason: `the image in use (${live.imageTag}) already has fingerprint ${build.shortFingerprint}` };
  }
  if (live.known) {
    return { run: true, blocked: false, reason: `the image in use has fingerprint ${live.fingerprint}, this source ${build.shortFingerprint}` };
  }
  if (firstGuestImage) {
    return { run: true, blocked: false, reason: `${FIRST_GUEST_IMAGE}: the image in use is unknown: ${live.reason}` };
  }
  return { run: false, blocked: true, reason: `the image in use is unknown: ${live.reason}` };
}

/** Why a blocked guest step stopped the deploy, and the two ways on. */
function firstGuestImageRefusal({ build, live }) {
  return [
    `The guest image in use has no known fingerprint (${live.reason}), so this deploy would build a new guest image (${build.tag}) and start every new preview from it. That first switch is never automatic.`,
    ...(live.kind === "unreachable" ? [`If /health only failed to answer, run the command again first (${FIRST_GUEST_IMAGE} is refused until /health answers).`] : []),
    "Choose one:",
    `  a) Host only, keep the guest image in use: ${DEPLOY} -- --host-only`,
    `  b) A new guest image as well. First check that H27 (the guest uses the base layer in place) is in the commit you deploy: without it new chats install slower than today (169 s against 46 s measured; ${FIRST_IMAGE_DOC}). Then: ${DEPLOY} -- ${FIRST_GUEST_IMAGE}`,
  ];
}

function shown(value, pattern) {
  if (value === undefined || value === null) return "missing";
  return typeof value === "string" && pattern.test(value) ? value : "invalid";
}

/** Problems with a smoke machine's agent /health; empty when the image is right. */
function checkGuestHealth(health, expected) {
  const problems = [];
  if (health?.ok !== true) problems.push("agent /health is not ok");
  if (health?.chatId !== expected.chatId) problems.push("agent /health does not name the smoke machine");
  if (health?.release?.sourceSha !== expected.sourceSha) {
    problems.push(`release.sourceSha is ${shown(health?.release?.sourceSha, /^[a-f0-9]{40}$/)}, expected ${expected.sourceSha}`);
  }
  if (health?.release?.fingerprint !== expected.fingerprint) {
    problems.push(`release.fingerprint is ${shown(health?.release?.fingerprint, /^[a-f0-9]{64}$/)}, expected ${expected.fingerprint}`);
  }
  if (typeof health?.warm?.fingerprint !== "string" || !health.warm.fingerprint) {
    problems.push("warm.fingerprint is missing (no warm layer)");
  }
  const failed = health?.warm?.cache?.failed;
  if (failed !== 0) {
    // The image build never fails on a package it cannot cache, and Fly's
    // build cache keeps that layer: the same build again gives the same image.
    problems.push(`warm.cache.failed is ${Number.isFinite(failed) ? failed : "missing"}, expected 0 (packages in warm/cache-packages.json are missing from the image's npm cache; if a download failed while the image was built, run the deploy again with ${GUEST_NO_CACHE} to rebuild every layer; if it fails again, a package in the list cannot be installed: fix it with npm run preview-warm:write, or deploy the host alone with --host-only)`);
  }
  return problems;
}

/** The `fly machine exec` command that starts the image self-test detached. */
function selftestLaunchCommand(token, outFile) {
  return `/usr/bin/env SAJTMASKIN_GUEST_TOKEN=${token} /usr/local/bin/node ${SELFTEST_SCRIPT} --detach --out ${outFile} --max-seed-ms ${SELFTEST_MAX_SEED_MS}`;
}

const seconds = (ms) => (Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)} s` : "unknown");

/**
 * Problems with a finished self-test report, empty when it passed, and a one
 * line summary with the time per step. The seed is checked here as well, so a
 * report that does not show an in-place seed within the limit never passes.
 */
function checkSelftestReport(report) {
  const steps = Array.isArray(report?.steps) ? report.steps : [];
  const byName = new Map(steps.map((entry) => [entry?.step, entry]));
  const problems = [];
  if (report?.ok !== true) {
    const failed = steps.find((entry) => entry?.ok === false);
    problems.push(`the self-test failed${failed ? ` at ${failed.step}` : ""}: ${typeof report?.error === "string" ? report.error.slice(0, 600) : "no error reported"}`);
  } else {
    const missing = SELFTEST_STEPS.filter((name) => byName.get(name)?.ok !== true);
    if (missing.length > 0) problems.push(`the self-test reports ok without passing ${missing.join(", ")}`);
  }
  // A skipped check is never a pass: the real image has everything every check needs.
  for (const entry of Array.isArray(report?.skipped) ? report.skipped : []) {
    problems.push(`the self-test skipped ${entry?.check ?? "a check"} in ${entry?.step ?? "a step"}: ${entry?.reason ?? "no reason given"}`);
  }
  // The linked typecheck (guest/lib/linked-tree.js) must give both verdicts and keep live's tree clean.
  const link = byName.get("second-workspace")?.detail?.link;
  if (byName.get("second-workspace")?.ok === true) {
    const typecheck = link?.typecheck;
    if (
      typecheck?.skipped !== false ||
      typecheck.passExitCode !== 0 ||
      !Number.isInteger(typecheck.failExitCode) ||
      typecheck.failExitCode === 0 ||
      typecheck.buildInfoInVerify !== true ||
      !Array.isArray(link.buildInfoInLive) ||
      link.buildInfoInLive.length > 0
    ) {
      problems.push(`the self-test did not show a linked typecheck that passes a correct file and fails a wrong one (${JSON.stringify(link ?? null)})`);
    }
  }
  const seed = byName.get("seed");
  const limit = Number.isFinite(report?.limits?.maxSeedMs) ? Math.min(report.limits.maxSeedMs, SELFTEST_MAX_SEED_MS) : SELFTEST_MAX_SEED_MS;
  if (seed?.ok === true && (seed.detail?.method !== "in-place" || !Number.isFinite(seed.ms) || seed.ms > limit)) {
    problems.push(`the seed was ${seed.detail?.method ?? "of unknown method"} in ${seconds(seed.ms)}, expected in-place within ${seconds(limit)}`);
  }
  const parts = [];
  if (seed) parts.push(`seed ${seed.detail?.method ?? "?"} ${seconds(seed.ms)} (limit ${seconds(limit)})`);
  if (byName.get("first-page")) parts.push(`first page ${seconds(byName.get("first-page").ms)}`);
  if (byName.get("add-package")) parts.push(`${typeof report?.package === "string" ? report.package : "a cached package"} added in ${seconds(byName.get("add-package").ms)}`);
  if (Number.isFinite(link?.typecheck?.passMs)) parts.push(`linked typecheck ${seconds(link.typecheck.passMs)}`);
  parts.push(`total ${seconds(report?.totalMs)}`);
  return { problems, summary: parts.join(", ") };
}

function parseJsonObject(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** The machines in a successful `fly machines list --json`; null when it failed or cannot be read. */
function parseMachineList({ ok, stdout }) {
  if (!ok) return null;
  try {
    const machines = JSON.parse(stdout);
    // An app without machines: flyctl renders its (possibly nil) list, so `[]` or `null`.
    if (machines === null) return [];
    return Array.isArray(machines) ? machines.filter((machine) => machine && typeof machine === "object") : null;
  } catch {
    // ... and without the JSON branch it prints "No machines are available on this app <name>".
    return /^no machines\b/i.test(stdout.trim()) ? [] : null;
  }
}

function machineIdOf(machine) {
  return typeof machine?.id === "string" && /^[a-z0-9]+$/.test(machine.id) ? machine.id : null;
}

function isGone(machine) {
  return machine?.state === "destroyed" || machine?.state === "destroying";
}

function isSmokeMachine(machine) {
  return machine?.config?.metadata?.[SMOKE_ROLE_KEY] === SMOKE_ROLE
    || (typeof machine?.name === "string" && machine.name.startsWith(SMOKE_NAME_PREFIX));
}

function destroyCommand(machineId, app) {
  return `fly machine destroy ${machineId} -a ${app} --force`;
}

/**
 * Starts ONE throwaway machine from the pushed image in the guest app, checks
 * the agent's /health from inside it, runs the image self-test there (H27:
 * the seed must be in place within 20 s, then next dev, the first page and a
 * cached package) and destroys it: also when a check fails and when the
 * command is interrupted (Ctrl-C, kill, closed terminal). Throws when the
 * image is not the expected one, when the self-test fails, when it was
 * interrupted and when the machine could not be removed; the host has not
 * been touched then.
 */
async function smokeTestGuestImage({
  build,
  fly,
  runFly,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  randomToken = () => crypto.randomBytes(24).toString("hex"),
  machineName = `${SMOKE_NAME_PREFIX}${build.sourceSha.slice(0, 9)}-${crypto.randomBytes(3).toString("hex")}`,
  selftestOut = `/tmp/sajtmaskin-selftest-${crypto.randomBytes(4).toString("hex")}.json`,
  signals = process,
  log = console.log,
  warn = console.warn,
}) {
  const token = randomToken();
  if (typeof token !== "string" || token.length < 16) throw new Error("Smoke test token is too short.");
  const redact = (text) => String(text ?? "").split(token).join("<redacted>");
  // Fly calls run from an empty directory: `fly` reads a fly.toml in its
  // working directory, and preview-host/ holds the HOST's (production) one.
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "preview-guest-smoke-"));
  const capture = (args, timeoutMs) => {
    const result = runFly(fly, args, {
      cwd: workDir, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: timeoutMs, windowsHide: true,
    }) ?? {};
    const ok = !result.error && result.status === 0;
    const lines = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const detail = lines.slice(-3).join(" | ") || result.error?.message || `exit ${result.status ?? "unknown"}`;
    return { ok, stdout: redact(result.stdout), detail: redact(detail) };
  };
  const listMachines = () => parseMachineList(capture(["machines", "list", "-a", build.app, "--json"], 60_000));

  let interrupted = null;
  const handlers = INTERRUPT_SIGNALS.map((signal) => [signal, () => {
    if (interrupted) return;
    interrupted = signal;
    warn(`Received ${signal}: destroying the smoke machine before stopping.`);
  }]);
  for (const [signal, handler] of handlers) signals.on(signal, handler);
  // The Fly calls are synchronous, so a signal handler can only run when the
  // event loop gets a turn: give it one after every call and stop there.
  const stopIfInterrupted = async () => {
    await new Promise((resolve) => setImmediate(resolve));
    if (interrupted) throw new Error(`interrupted by ${interrupted}`);
  };
  const step = async (args, timeoutMs) => {
    const result = capture(args, timeoutMs);
    await stopIfInterrupted();
    return result;
  };

  let machineId = null;
  let failure = null;
  try {
    log(`Smoke test: starting ${machineName} from ${build.imageRef} in ${build.app}. If this command is killed before it says the machine is destroyed, find it with fly machines list -a ${build.app} and destroy it.`);
    const run = await step([
      "machine", "run", build.imageRef, "-a", build.app, "--region", build.region,
      "--name", machineName, "--detach", "--restart", "no", "--rm", ...SMOKE_VM,
      "--metadata", `${SMOKE_ROLE_KEY}=${SMOKE_ROLE}`,
      "-e", `SAJTMASKIN_GUEST_TOKEN=${token}`,
      "-e", `SAJTMASKIN_GUEST_CHAT_ID=${machineName}`,
      "-e", `SAJTMASKIN_GUEST_PORT=${AGENT_PORT}`,
      "-e", "SAJTMASKIN_GUEST_DEV_PORT=3000",
    ], 180_000);
    if (!run.ok) throw new Error(`fly machine run failed (${run.detail})`);
    const listed = parseMachineList(await step(["machines", "list", "-a", build.app, "--json"], 60_000));
    machineId = machineIdOf(listed?.find((machine) => machine.name === machineName));
    if (!machineId) throw new Error(`the started machine ${machineName} is not listed in ${build.app}`);
    log(`Smoke machine ${machineId} is running. If this command is killed, destroy it by hand: ${destroyCommand(machineId, build.app)}`);
    const waited = await step(["machine", "wait", machineId, "-a", build.app, "--state", "started", "--wait-timeout", "120s"], 150_000);
    if (!waited.ok) throw new Error(`machine ${machineId} did not reach started (${waited.detail})`);

    let health = null;
    let lastProblem = "no answer";
    for (let attempt = 1; attempt <= HEALTH_ATTEMPTS && !health; attempt += 1) {
      const exec = await step([
        "machine", "exec", machineId, "-a", build.app, "--timeout", "30",
        `wget -qO- --header x-sajtmaskin-guest-token:${token} http://127.0.0.1:${AGENT_PORT}/health`,
      ], 60_000);
      health = exec.ok ? parseJsonObject(exec.stdout) : null;
      if (!health) {
        // `fly machine exec` exits 0 also when the command in the machine
        // failed (it prints "Exit code: N"), so show what it printed.
        lastProblem = exec.ok ? `the answer was not JSON: ${exec.detail}` : exec.detail;
        if (attempt < HEALTH_ATTEMPTS) {
          await sleep(HEALTH_DELAY_MS);
          await stopIfInterrupted();
        }
      }
    }
    if (!health) throw new Error(`the agent did not answer /health (${lastProblem})`);
    const problems = checkGuestHealth(health, {
      chatId: machineName, sourceSha: build.sourceSha, fingerprint: build.fingerprint,
    });
    if (problems.length > 0) throw new Error(problems.join("; "));
    log(`Smoke test: agent release ${build.sourceSha.slice(0, 9)}/${build.shortFingerprint}, warm layer present, warm.cache.failed 0.`);

    // H27: what a new chat does, inside the machine: seed in place, next dev,
    // the first page, one package from the npm cache. Started once (a second
    // start would find the baseline used up); the result file is then read.
    log(`Smoke test: image self-test in ${machineId} (the seed must be in place within ${seconds(SELFTEST_MAX_SEED_MS)}).`);
    const launched = await step([
      "machine", "exec", machineId, "-a", build.app, "--timeout", "30", selftestLaunchCommand(token, selftestOut),
    ], 60_000);
    const launchAnswer = launched.ok ? parseJsonObject(launched.stdout) : null;
    if (launchAnswer?.detached !== true) {
      throw new Error(`the image self-test did not start (${launched.ok ? `the answer was not the detached launch: ${launched.detail}` : launched.detail})`);
    }
    let report = null;
    let lastRead = "no result yet";
    for (let poll = 1; poll <= SELFTEST_POLLS && !report; poll += 1) {
      await sleep(SELFTEST_POLL_DELAY_MS);
      await stopIfInterrupted();
      const read = await step(["machine", "exec", machineId, "-a", build.app, "--timeout", "30", `cat ${selftestOut}`], 60_000);
      const parsed = read.ok ? parseJsonObject(read.stdout) : null;
      if (parsed?.running === false) report = parsed;
      else lastRead = parsed?.running === true ? "still running" : read.detail;
    }
    if (!report) {
      throw new Error(`the image self-test did not finish within ${SELFTEST_POLLS} reads ${seconds(SELFTEST_POLL_DELAY_MS)} apart (last: ${lastRead})`);
    }
    const selftest = checkSelftestReport(report);
    if (selftest.problems.length > 0) throw new Error(`${selftest.problems.join("; ")} (${selftest.summary})`);
    log(`Smoke test passed: ${selftest.summary}.`);
  } catch (error) {
    failure = error;
  }

  // Always: remove the machine, then say what is left. A machine that stays
  // is an error, never only a warning that scrolls past.
  let leftBehind = null;
  try {
    let listedAfter = null;
    if (!machineId) {
      listedAfter = listMachines();
      if (listedAfter === null) {
        leftBehind = `the machines in ${build.app} could not be listed, so ${machineName} may still be running: check fly machines list -a ${build.app} and destroy it`;
      } else {
        machineId = machineIdOf(listedAfter.find((machine) => machine.name === machineName && !isGone(machine)));
      }
    }
    if (machineId) {
      const destroyArgs = ["machine", "destroy", machineId, "-a", build.app, "--force"];
      let destroyed = capture(destroyArgs, 120_000);
      if (!destroyed.ok) destroyed = capture(destroyArgs, 120_000);
      listedAfter = listMachines();
      const remaining = listedAfter?.find((machine) => machine.id === machineId && !isGone(machine)) ?? null;
      if (destroyed.ok || (listedAfter !== null && !remaining)) {
        log(`Smoke machine ${machineId} destroyed.`);
        if (destroyed.ok && remaining) {
          warn(`Fly still lists smoke machine ${machineId} (state ${shown(remaining.state, /^[a-z_]+$/)}). If it stays, destroy it by hand: ${destroyCommand(machineId, build.app)}`);
        }
      } else {
        leftBehind = `smoke machine ${machineId} could not be destroyed (${destroyed.detail}): destroy it by hand with ${destroyCommand(machineId, build.app)}`;
      }
    } else if (!leftBehind) {
      log(`No smoke machine named ${machineName} is left in ${build.app}.`);
    }
    const older = (listedAfter ?? [])
      .filter((machine) => isSmokeMachine(machine) && !isGone(machine) && machine.name !== machineName && machineIdOf(machine));
    if (older.length > 0) {
      warn(`Smoke machines from an earlier run are still in ${build.app}: ${older.map((machine) => destroyCommand(machine.id, build.app)).join("  and  ")}`);
    }
  } catch (error) {
    leftBehind = `the cleanup failed (${redact(error?.message)}), so ${machineName} may still be running: check fly machines list -a ${build.app} and destroy it`;
  } finally {
    for (const [signal, handler] of handlers) signals.off(signal, handler);
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  const unchanged = "Nothing was staged and the host is unchanged.";
  if (interrupted) {
    throw new Error(`Guest smoke test interrupted by ${interrupted}. ${leftBehind ? `NOT CLEANED UP: ${leftBehind}.` : "No smoke machine is left."} ${unchanged}`);
  }
  if (failure) {
    throw new Error(`Guest smoke test failed for ${build.imageRef}: ${redact(failure.message)}.${leftBehind ? ` NOT CLEANED UP: ${leftBehind}.` : ""} ${unchanged}`);
  }
  if (leftBehind) {
    throw new Error(`Guest smoke test passed for ${build.imageRef}, but ${leftBehind}. Then run the deploy again. ${unchanged}`);
  }
}

module.exports = {
  ALLOW_UNKNOWN_STAGED_GUEST_IMAGE,
  APPLY_STAGED_GUEST_IMAGE,
  FIRST_GUEST_IMAGE,
  GUEST_IMAGE_SECRET,
  GUEST_NO_CACHE,
  SELFTEST_POLLS,
  checkGuestHealth,
  checkSelftestReport,
  decideGuestStep,
  describeLiveGuest,
  firstGuestImageRefusal,
  guestBuildArgs,
  materializeGuestBuild,
  readGuestBuild,
  readStagedGuestImage,
  rollbackCommands,
  selftestLaunchCommand,
  smokeTestGuestImage,
  stageGuestImageArgs,
  stagedGuestImageRefusal,
  unknownStagedGuestImageRefusal,
  watchInterrupts,
};
