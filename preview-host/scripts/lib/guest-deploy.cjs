'use strict';

// H22: the guest-image half of `npm --prefix preview-host run deploy`.
//
// Every Fly call goes through the caller's injected `runFly`, so the whole
// flow is tested without Fly (scripts/test-guest-release.mjs). The smoke
// test's guest token is random, lives only in the throwaway machine and the
// two Fly commands that need it, and is redacted from anything printed.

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

function guestBuildArgs(build) {
  return [
    "deploy", "--build-only", "--push", "--remote-only", "--config", "fly.toml",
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
    `fly secrets set --stage -a ${hostApp} PREVIEW_GUEST_IMAGE=${previousImageRef ?? "<previous image>"}`,
    "npm --prefix preview-host run deploy -- --host-only",
  ];
}

/** What the live host's /health says about the guest image in use. */
function describeLiveGuest({ health, error }) {
  if (error) {
    return { known: false, imageTag: null, fingerprint: null, reason: `health request failed: ${error.message || "unknown error"}` };
  }
  const guest = health?.guest;
  if (!guest || typeof guest !== "object") {
    return { known: false, imageTag: null, fingerprint: null, reason: "the live host does not report guest (it predates H22)" };
  }
  const imageTag = isImageTag(guest.imageTag) ? guest.imageTag : null;
  if (!imageTag) {
    return { known: false, imageTag: null, fingerprint: null, reason: "the live host reports no guest image" };
  }
  const fingerprint = typeof guest.fingerprint === "string" && /^[a-f0-9]{12}$/.test(guest.fingerprint) ? guest.fingerprint : null;
  if (!fingerprint) {
    return { known: false, imageTag, fingerprint: null, reason: `the tag ${imageTag} carries no fingerprint (built before H22)` };
  }
  return { known: true, imageTag, fingerprint, reason: null };
}

function decideGuestStep({ hostOnly, build, live }) {
  if (hostOnly) return { run: false, reason: "--host-only" };
  if (live.known && live.fingerprint === build.shortFingerprint) {
    return { run: false, reason: `the image in use (${live.imageTag}) already has fingerprint ${build.shortFingerprint}` };
  }
  if (live.known) {
    return { run: true, reason: `the image in use has fingerprint ${live.fingerprint}, this source ${build.shortFingerprint}` };
  }
  return { run: true, reason: `the image in use is unknown: ${live.reason}` };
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
    problems.push(`warm.cache.failed is ${Number.isFinite(failed) ? failed : "missing"}, expected 0`);
  }
  return problems;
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

function findMachineId(listOutput, name) {
  const machines = (() => {
    try {
      return JSON.parse(listOutput);
    } catch {
      return null;
    }
  })();
  const match = Array.isArray(machines) ? machines.find((machine) => machine?.name === name) : null;
  return typeof match?.id === "string" && /^[a-z0-9]+$/.test(match.id) ? match.id : null;
}

/**
 * Starts ONE throwaway machine from the pushed image in the guest app, checks
 * the agent's /health from inside it and always destroys it. Throws when the
 * image is not the expected one; the host has not been touched at that point.
 */
async function smokeTestGuestImage({
  build,
  fly,
  runFly,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  randomToken = () => crypto.randomBytes(24).toString("hex"),
  machineName = `smoke-${build.sourceSha.slice(0, 9)}-${crypto.randomBytes(3).toString("hex")}`,
  log = console.log,
  warn = console.warn,
}) {
  const token = randomToken();
  if (typeof token !== "string" || token.length < 16) throw new Error("Smoke test token is too short.");
  const redact = (text) => String(text ?? "").split(token).join("<redacted>");
  const capture = (args, timeoutMs) => {
    const result = runFly(fly, args, {
      stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: timeoutMs, windowsHide: true,
    }) ?? {};
    const ok = !result.error && result.status === 0;
    const lines = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const detail = lines.slice(-3).join(" | ") || result.error?.message || `exit ${result.status ?? "unknown"}`;
    return { ok, stdout: redact(result.stdout), detail: redact(detail) };
  };
  const listMachineId = () => findMachineId(capture(["machines", "list", "-a", build.app, "--json"], 60_000).stdout, machineName);

  let machineId = null;
  try {
    log(`Smoke test: starting ${machineName} from ${build.imageRef} in ${build.app}.`);
    const run = capture([
      "machine", "run", build.imageRef, "-a", build.app, "--region", build.region,
      "--name", machineName, "--detach", "--restart", "no", ...SMOKE_VM,
      "-e", `SAJTMASKIN_GUEST_TOKEN=${token}`,
      "-e", `SAJTMASKIN_GUEST_CHAT_ID=${machineName}`,
      "-e", `SAJTMASKIN_GUEST_PORT=${AGENT_PORT}`,
      "-e", "SAJTMASKIN_GUEST_DEV_PORT=3000",
    ], 180_000);
    if (!run.ok) throw new Error(`fly machine run failed (${run.detail})`);
    machineId = listMachineId();
    if (!machineId) throw new Error(`the started machine ${machineName} is not listed in ${build.app}`);
    const waited = capture(["machine", "wait", machineId, "-a", build.app, "--state", "started", "--wait-timeout", "120s"], 150_000);
    if (!waited.ok) throw new Error(`machine ${machineId} did not reach started (${waited.detail})`);

    let health = null;
    let lastProblem = "no answer";
    for (let attempt = 1; attempt <= HEALTH_ATTEMPTS && !health; attempt += 1) {
      const exec = capture([
        "machine", "exec", machineId, "-a", build.app, "--timeout", "30",
        `wget -qO- --header x-sajtmaskin-guest-token:${token} http://127.0.0.1:${AGENT_PORT}/health`,
      ], 60_000);
      health = exec.ok ? parseJsonObject(exec.stdout) : null;
      if (!health) {
        lastProblem = exec.ok ? "the answer was not JSON" : exec.detail;
        if (attempt < HEALTH_ATTEMPTS) await sleep(HEALTH_DELAY_MS);
      }
    }
    if (!health) throw new Error(`the agent did not answer /health (${lastProblem})`);
    const problems = checkGuestHealth(health, {
      chatId: machineName, sourceSha: build.sourceSha, fingerprint: build.fingerprint,
    });
    if (problems.length > 0) throw new Error(problems.join("; "));
    log(`Smoke test passed: agent release ${build.sourceSha.slice(0, 9)}/${build.shortFingerprint}, warm layer present, warm.cache.failed 0.`);
  } catch (error) {
    throw new Error(`Guest smoke test failed for ${build.imageRef}: ${redact(error.message)}. The host is unchanged.`);
  } finally {
    machineId = machineId ?? listMachineId();
    if (machineId) {
      const destroyed = capture(["machine", "destroy", machineId, "-a", build.app, "--force"], 120_000);
      if (destroyed.ok) log(`Smoke machine ${machineId} destroyed.`);
      else warn(`Could not destroy smoke machine ${machineId} (${destroyed.detail}). Destroy it by hand: fly machine destroy ${machineId} -a ${build.app} --force`);
    } else {
      warn(`No smoke machine named ${machineName} is listed in ${build.app}; check with fly machines list -a ${build.app}.`);
    }
  }
}

module.exports = {
  checkGuestHealth,
  decideGuestStep,
  describeLiveGuest,
  guestBuildArgs,
  materializeGuestBuild,
  readGuestBuild,
  rollbackCommands,
  smokeTestGuestImage,
  stageGuestImageArgs,
};
