"use strict";

// SM-080: project runtime inside the project's own Fly Machine.
//
// When `PREVIEW_HOST_ISOLATION=machine`, the boot path in process-lifecycle.js
// calls into this module instead of writing a workspace under /data and
// spawning npm on the host. The host keeps the session store, the boot
// serialization, readiness verdicts and the public proxy; the guest agent
// (../../guest/agent.js) owns files, install and the dev process.
//
// No function here ever falls back to the shared host: a missing machine,
// unreachable agent or identity mismatch throws, and the caller records the
// boot as failed.

const { EventEmitter } = require("node:events");

const { readStoreSync } = require("../store.js");
const { isMachineIsolation } = require("../machines/isolation-config.js");
const {
  destroyProjectMachine,
  ensureProjectMachine,
  guestForChat,
  listProjectMachineRecords,
} = require("../machines/project-machines.js");
const { machineIsolationConfig } = require("../machines/isolation-config.js");
const {
  BINARY_BASE64_PREFIX,
  materializeBinaryContent,
  patchNextConfigInFilesJson,
} = require("./workspace-files.js");
const {
  INSTALL_TIMEOUT_MS,
  classifyInstallFailure,
  dependencyFingerprint,
  canInstallOnWarmBase,
  installMetrics,
  isNoSpaceInstallFailure,
  isPeerDependencyInstallFailure,
  resolveInstallCommand,
  verifyInstalledDependencies,
} = require("./package-install.js");
const {
  activePreviewSocketCount,
  activeVerifyChatKeys,
  appendRuntimeLog,
  clipVerifyOutput,
  findSessionByChatId,
  inflightBootByChat,
  isHmrProxyEnabled,
  runtimeChildren,
  safeChatKey,
} = require("./shared.js");

const LIVE_WORKSPACE = "live";
const REMOTE_POLL_INTERVAL_MS = 2000;
const REMOTE_POLL_FAILURE_LIMIT = 8;

function isMachineRuntime() {
  return isMachineIsolation();
}

/**
 * Transport form of a file snapshot for the guest: binary envelopes are
 * decoded here (same compatibility shield as the on-disk writer) and the
 * preview basePath is injected into next.config in memory.
 */
function prepareGuestFiles(filesJson) {
  const patched = patchNextConfigInFilesJson(filesJson || {});
  const out = {};
  for (const [relPath, content] of Object.entries(patched)) {
    if (typeof content === "string" && content.startsWith(BINARY_BASE64_PREFIX)) {
      out[relPath] = { encoding: "base64", content: materializeBinaryContent(content).toString("base64") };
    } else {
      out[relPath] = { encoding: "utf8", content: String(content) };
    }
  }
  return out;
}

function installEnvOverrides() {
  return {
    NODE_ENV: "development",
    NPM_CONFIG_PRODUCTION: "false",
    NPM_CONFIG_OMIT: "",
    NPM_CONFIG_PREFER_OFFLINE: "true",
  };
}

function describeSilentExit(attempt) {
  return `(no output captured; exit ${attempt.exitCode ?? "unknown"}${attempt.signal ? `, signal ${attempt.signal}` : ""})`;
}

/**
 * Guest-side counterpart of `runInstallCommandWithFallback`: primary
 * command, then the compatibility fallback on peer conflicts (or always, for
 * package managers whose fallback is just "non-frozen"). ENOSPC inside the
 * guest is the project's own rootfs, so there is no cache purge to try.
 */
async function runInstallAttemptsInGuest(guest, workspace, install) {
  const timeoutMs = INSTALL_TIMEOUT_MS > 0 ? INSTALL_TIMEOUT_MS : undefined;
  const runAttempt = async (command) => {
    const result = await guest.exec(workspace, {
      command,
      timeoutMs,
      env: installEnvOverrides(),
    });
    return { ...result, clippedOutput: clipVerifyOutput("install", result.output) };
  };
  const primary = await runAttempt(install.command);
  if (primary.exitCode === 0) {
    return {
      passed: true,
      exitCode: 0,
      durationMs: primary.durationMs,
      output: install.successLabel,
      usedFallback: false,
      peerConflictDetected: false,
      installKind: "strict_pass",
    };
  }
  const diskFull = isNoSpaceInstallFailure(primary.output);
  const peerConflictDetected = isPeerDependencyInstallFailure(primary.output);
  if (!diskFull && (peerConflictDetected || install.alwaysAllowFallback) && install.fallbackCommand) {
    const fallback = await runAttempt(install.fallbackCommand);
    if (fallback.exitCode === 0) {
      return {
        passed: true,
        exitCode: 0,
        durationMs: primary.durationMs + fallback.durationMs,
        output: [
          install.successLabel,
          peerConflictDetected
            ? `[quality-warning] Peer dependency conflict detected. Compatibility fallback used: ${install.fallbackLogLabel}.`
            : `[quality-warning] Primary install failed. Compatibility fallback used: ${install.fallbackLogLabel}.`,
        ].join("\n"),
        usedFallback: true,
        peerConflictDetected,
        installKind: "fallback",
      };
    }
    return {
      passed: false,
      exitCode: fallback.exitCode,
      failureReason: classifyInstallFailure(fallback.clippedOutput, fallback.exitCode, fallback.signal),
      primaryFailureReason: classifyInstallFailure(primary.clippedOutput, primary.exitCode, primary.signal),
      durationMs: primary.durationMs + fallback.durationMs,
      output: [
        `[primary] ${install.logLabel} failed:`,
        primary.clippedOutput || describeSilentExit(primary),
        "",
        `[fallback] ${install.fallbackLogLabel} failed:`,
        fallback.clippedOutput || describeSilentExit(fallback),
      ].join("\n"),
      signal: fallback.signal ?? primary.signal ?? null,
      usedFallback: true,
      peerConflictDetected,
    };
  }
  return {
    passed: false,
    exitCode: primary.exitCode,
    failureReason: diskFull
      ? "no_space"
      : classifyInstallFailure(primary.clippedOutput, primary.exitCode, primary.signal),
    durationMs: primary.durationMs,
    output: primary.clippedOutput || describeSilentExit(primary),
    signal: primary.signal ?? null,
    usedFallback: false,
    peerConflictDetected,
  };
}

/**
 * H22: one host log line (Fly logs) per installation in a guest, so a guest
 * image change can be compared before and after without opening sessions.
 * Only how node_modules was reached and how long it took: no chat id, file,
 * package name or command output.
 */
function guestInstallLogLine(metrics, { ok = true, failureReason = null } = {}) {
  return `[preview-host] guest-install ${JSON.stringify({
    installType: metrics.installType,
    durationMs: Number.isFinite(metrics.durationMs) ? Math.round(metrics.durationMs) : null,
    deltaPackageCount: Number.isFinite(metrics.deltaPackageCount) ? metrics.deltaPackageCount : null,
    ok,
    ...(ok ? {} : { failureReason: typeof failureReason === "string" ? failureReason : "unknown" }),
  })}`;
}

function writeGuestInstallLogLine(line) {
  console.log(line);
}

/**
 * Guest-side counterpart of `runInstallCommand`: fingerprint skip, warm
 * seed, install + fallback, dependency postcondition, fingerprint stamp and
 * stale-lockfile round trip. Same outcome shape as the host version so the
 * boot path's session bookkeeping is unchanged.
 */
async function installInGuest({
  guest,
  workspace,
  filesJson,
  previewSessionId,
  log,
  writeInstallLogLine = writeGuestInstallLogLine,
}) {
  const emit = log ?? (previewSessionId ? (message) => appendRuntimeLog(previewSessionId, message) : async () => {});
  const startedAtMs = Date.now();
  const fingerprint = dependencyFingerprint(filesJson);
  const install = resolveInstallCommand(filesJson);
  const state = await guest.state(workspace);
  const priorFingerprint = state?.dependencyState?.fingerprint ?? null;
  if (
    fingerprint &&
    priorFingerprint === fingerprint &&
    state.hasNodeModules === true &&
    !install.lockfileStale
  ) {
    await emit(`Skipping install in guest; dependency fingerprint unchanged (${fingerprint.slice(0, 12)}).`);
    return {
      installed: false,
      skipped: true,
      usedFallback: false,
      peerConflictDetected: false,
      installKind: "skipped",
      dependencyFingerprint: fingerprint,
      ...installMetrics("skip", startedAtMs),
    };
  }
  // Why the guest did not hand out its warm baseline (for example `warm_in_use`:
  // another workspace in this machine already uses it), for the install log.
  let warmRefusal = null;
  if (!install.lockfileStale) {
    const seeded = await guest.seedNodeModules(workspace, { fingerprint, from: "warm" }).catch(() => null);
    warmRefusal = typeof seeded?.reason === "string" ? seeded.reason : null;
    if (seeded?.seeded) {
      await emit(`Seeded node_modules from the guest image's warm layer (fingerprint ${fingerprint.slice(0, 12)}, ${seeded.method ?? "copy"}).`);
      const warmMetrics = installMetrics("warm-seed", startedAtMs, "warm", {
        seedMethod: seeded.method,
        seedDurationMs: seeded.durationMs,
      });
      writeInstallLogLine(guestInstallLogLine(warmMetrics));
      return {
        installed: true,
        skipped: false,
        usedFallback: false,
        peerConflictDetected: false,
        installKind: "strict_pass",
        dependencyFingerprint: fingerprint,
        ...warmMetrics,
      };
    }
  }
  // Base seed: the project is the warm baseline plus extra packages. Start from
  // the baseline tree and let the package manager install only what is missing
  // (from the image's npm cache). An older guest image ignores `mode` and
  // answers `seeded: false`, which leaves the full install below unchanged.
  let baseSeed = null;
  // Not when node_modules already exists: `npm install` on the project's own
  // tree is already a delta install, and replacing it would redo earlier work.
  if (state?.hasNodeModules !== true && canInstallOnWarmBase(filesJson, install)) {
    const seeded = await guest
      .seedNodeModules(workspace, { fingerprint, from: "warm", mode: "base" })
      .catch(() => null);
    if (seeded?.seeded === true && seeded.mode === "base") {
      baseSeed = {
        seedMethod: seeded.method,
        seedDurationMs: seeded.durationMs,
        deltaPackageCount: Array.isArray(seeded.deltaPackages) ? seeded.deltaPackages.length : undefined,
      };
      await emit(
        `Seeded the warm baseline node_modules (${seeded.method ?? "copy"}); installing ${baseSeed.deltaPackageCount ?? "the"} extra package(s) on top with ${install.logLabel}.`,
      );
    } else if (typeof seeded?.reason === "string") {
      warmRefusal = seeded.reason;
    }
  }
  if (!baseSeed) {
    const notUsed =
      warmRefusal && warmRefusal !== "fingerprint_mismatch" ? ` (warm baseline not used: ${warmRefusal})` : "";
    await emit(
      `Dependency fingerprint changed in guest (prior=${priorFingerprint ? priorFingerprint.slice(0, 12) : "none"}, next=${fingerprint.slice(0, 12)}); installing with ${install.logLabel}${notUsed}.`,
    );
  }
  const checkPostcondition = () =>
    verifyInstalledDependencies(null, filesJson, {
      packageManager: install.packageManager,
      commandRunner: (command, options) =>
        guest.exec(workspace, { command, timeoutMs: options?.timeoutMs ?? 60_000, env: { NODE_ENV: "development" } }),
      existsProbe: async (name) => {
        const probe = `node_modules/${name}`;
        const probed = await guest.state(workspace, { probes: [probe] });
        return probed?.probes?.[probe] === true;
      },
    });
  let installResult = await runInstallAttemptsInGuest(guest, workspace, install);
  let postcondition = installResult.passed ? await checkPostcondition() : null;
  if (baseSeed && (!installResult.passed || !postcondition?.ok)) {
    // The seeded tree must never be the reason a boot fails: drop it and run
    // the same full install an unseeded workspace gets.
    await emit(
      `Install on the warm baseline did not hold (${installResult.passed ? `missing ${postcondition.missing.join(", ")}` : (installResult.failureReason ?? "install failed")}); removing node_modules and running a full install.`,
    );
    await guest.patchWorkspace(workspace, {}, ["node_modules"]);
    baseSeed = null;
    installResult = await runInstallAttemptsInGuest(guest, workspace, install);
    postcondition = installResult.passed ? await checkPostcondition() : null;
  }
  const installType = baseSeed ? "base-seed" : "cold-install";
  const metrics = () => installMetrics(installType, startedAtMs, baseSeed ? "warm" : null, baseSeed);
  if (!installResult.passed) {
    const failureReason = installResult.failureReason ?? "unknown";
    const priorReason =
      installResult.primaryFailureReason && installResult.primaryFailureReason !== failureReason
        ? ` after ${installResult.primaryFailureReason}`
        : "";
    await emit(`${install.logLabel} failed in guest (${failureReason}${priorReason}).\n${installResult.output}`);
    const error = new Error(
      `${install.logLabel} failed with exit code ${installResult.exitCode ?? "unknown"} (${failureReason}${priorReason})`,
    );
    const failedMetrics = metrics();
    writeInstallLogLine(guestInstallLogLine(failedMetrics, { ok: false, failureReason }));
    error.installDiagnostics = {
      exitCode: installResult.exitCode ?? null,
      signal: installResult.signal ?? null,
      failureReason,
      runtime: "machine",
      npmDebugLog: null,
      ...failedMetrics,
    };
    throw error;
  }
  if (!postcondition.ok) {
    await emit(
      `${install.logLabel} exited 0 in guest but the dependency postcondition failed (checked via ${postcondition.checkedWith}): missing ${postcondition.missing.join(", ")}.`,
    );
    writeInstallLogLine(guestInstallLogLine(metrics(), { ok: false, failureReason: "postcondition_failed" }));
    throw new Error(
      `Dependency postcondition failed after install: missing ${postcondition.missing.join(", ")} (checked via ${postcondition.checkedWith}).`,
    );
  }
  await guest.writeDepsState(workspace, fingerprint, { usedFallback: Boolean(installResult.usedFallback) });
  await emit(
    installResult.usedFallback
      ? `${install.logLabel} fell back to ${install.fallbackLogLabel} in guest and succeeded.`
      : `${install.logLabel} completed in guest.`,
  );
  const outcome = {
    installed: true,
    skipped: false,
    packageManager: install.packageManager,
    usedFallback: Boolean(installResult.usedFallback),
    peerConflictDetected: Boolean(installResult.peerConflictDetected),
    installKind: installResult.usedFallback ? "fallback" : "strict_pass",
    dependencyFingerprint: fingerprint,
    installOutput: installResult.output,
    ...metrics(),
  };
  writeInstallLogLine(guestInstallLogLine(outcome));
  if (install.lockfileStale) {
    for (const name of install.packageManager === "pnpm"
      ? ["pnpm-lock.yaml", "pnpm-lock.yml"]
      : install.packageManager === "yarn"
        ? ["yarn.lock"]
        : ["package-lock.json"]) {
      const file = await guest.readFile(workspace, name).catch(() => null);
      if (file?.exists && typeof file.content === "string" && file.content.length > 0) {
        outcome.regeneratedLockfile = { path: name, content: file.content };
        outcome.staleCleared = true;
        await emit(`Regenerated ${name} in guest after non-frozen install; returning it for persistence.`);
        break;
      }
    }
  }
  return outcome;
}

/**
 * Boot phase 1 for a machine runtime: ensure the project's machine, sync the
 * full file snapshot and install. Returns the guest handle the dev server is
 * started on.
 */
async function syncAndInstallInMachine({ chatId, previewSessionId, filesJson }) {
  const log = (message) => appendRuntimeLog(previewSessionId, message);
  const { guest, record } = await ensureProjectMachine(chatId, { log });
  await guest.putWorkspace(LIVE_WORKSPACE, prepareGuestFiles(filesJson));
  await log(`Synced ${Object.keys(filesJson).length} file(s) to guest machine ${record.machineId}.`);
  const installOutcome = await installInGuest({
    guest,
    workspace: LIVE_WORKSPACE,
    filesJson,
    previewSessionId,
  });
  return { guest, record, installOutcome };
}

/** Diff write into the live guest workspace (hot patch / adopted patch). */
async function patchWorkspaceInMachine(chatId, files, removedPaths = []) {
  const guest = guestForChat(chatId);
  if (!guest) {
    const error = new Error("No guest machine is recorded for this chat; cannot patch its workspace.");
    error.code = "PREVIEW_GUEST_MISSING";
    throw error;
  }
  await guest.patchWorkspace(LIVE_WORKSPACE, prepareGuestFiles(files || {}), removedPaths);
}

/**
 * A child-process-shaped handle for the guest's dev process so the existing
 * tracked-runtime bookkeeping (exit handler, output ring, stop path) keeps
 * working unchanged. Polls `/dev/status`; emits `exit`/`close` once the
 * remote process is gone or the agent stops answering.
 */
function createRemoteDevChild({ guest, generation, chatId }) {
  const child = new EventEmitter();
  child.remote = true;
  child.chatId = chatId;
  child.generation = generation;
  child.pid = null;
  child.exitCode = null;
  child.signalCode = null;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  let cursor = 0;
  let failures = 0;
  let settled = false;
  let timer = null;

  function settle(code, signal) {
    if (settled) return;
    settled = true;
    if (timer) clearInterval(timer);
    child.exitCode = typeof code === "number" ? code : signal ? null : 1;
    child.signalCode = signal ?? null;
    const reportedCode = child.exitCode;
    child.emit("exit", reportedCode, child.signalCode);
    child.emit("close", reportedCode, child.signalCode);
  }

  async function poll() {
    if (settled) return;
    let status;
    try {
      status = await guest.devStatus({ since: cursor });
      failures = 0;
    } catch (error) {
      failures += 1;
      if (failures >= REMOTE_POLL_FAILURE_LIMIT) {
        child.stderr.emit(
          "data",
          `[preview-host] guest agent unreachable (${error instanceof Error ? error.message : "unknown"}); treating dev process as dead.\n`,
        );
        settle(null, "SIGKILL");
      }
      return;
    }
    if (settled) return;
    for (const line of Array.isArray(status.lines) ? status.lines : []) {
      child.stdout.emit("data", `${line}\n`);
    }
    if (Number.isSafeInteger(status.outputCursor)) cursor = Math.max(cursor, status.outputCursor);
    if (status.generation !== generation) {
      settle(null, "SIGTERM");
      return;
    }
    if (status.running !== true) {
      settle(status.exitCode, status.signal ?? null);
    }
  }

  child.stopRemote = async () => {
    if (settled) return;
    try {
      const result = await guest.devStop({ generation });
      settle(result?.exitCode ?? null, result?.signal ?? (result?.stopped ? "SIGTERM" : null));
    } catch {
      settle(null, "SIGKILL");
    }
  };
  child.kill = () => {
    void child.stopRemote();
    return true;
  };

  timer = setInterval(() => {
    void poll();
  }, REMOTE_POLL_INTERVAL_MS);
  timer.unref?.();
  return child;
}

/** Boot phase 2: start `npm run dev` inside the guest and return the handle. */
async function startRemoteDevServer({ chatId, previewSessionId, guest, runId }) {
  const config = machineIsolationConfig();
  const devPort = config.devPort;
  const basePath = `/${chatId}`;
  const started = await guest.devStart({
    args: ["run", "dev", "--", "--hostname", "127.0.0.1", "--port", String(devPort)],
    env: {
      NEXT_TELEMETRY_DISABLED: "1",
      SAJTMASKIN_PREVIEW_BASE_PATH: basePath,
      SAJTMASKIN_PREVIEW_DISABLE_HMR: isHmrProxyEnabled()
        ? "false"
        : (process.env.SAJTMASKIN_PREVIEW_DISABLE_HMR ?? "true"),
      ...(runId ? { SAJTMASKIN_PREVIEW_RUN_ID: runId } : {}),
    },
  });
  const generation = Number.isSafeInteger(started?.generation) ? started.generation : 0;
  await appendRuntimeLog(
    previewSessionId,
    `Started dev runtime in guest machine (generation ${generation}, dev port ${devPort}).`,
  );
  return {
    child: createRemoteDevChild({ guest, generation, chatId }),
    target: guest.proxyTarget(),
    devPort,
  };
}

// --- Idle destroy ----------------------------------------------------------
//
// Hibernate and the dev-runtime idle reaper only stop `next dev`; the guest
// stays up so a quick return restarts the dev process on warm files. Once the
// guest has been idle for `PREVIEW_GUEST_IDLE_DESTROY_MS` it is destroyed (not
// stopped: a stopped Machine loses its rootfs, so there is nothing to keep)
// and the next visit creates a new one. Never while a boot, verify, live dev
// process or open preview socket uses it.
//
// The idle clock is the latest of: activity noted in memory (dev runtime
// traffic when it stops, hibernate, verify end, anything busy seen by the
// sweep), the record's create/start time, and this host process's start. The
// last one covers guests with no tracked runtime after a host restart: they
// get one full window to be reclaimed by a reconnecting viewer.

const HOST_STARTED_AT_MS = Date.now();
const guestActivityByChat = new Map();

function noteGuestActivity(chatId, atMs = Date.now()) {
  if (!isMachineRuntime() || typeof chatId !== "string" || !chatId || !Number.isFinite(atMs)) return;
  if (atMs > (guestActivityByChat.get(chatId) ?? 0)) guestActivityByChat.set(chatId, atMs);
}

function liveTrackedRuntimeForChat(chatId) {
  for (const tracked of runtimeChildren.values()) {
    if (tracked?.chatId === chatId && tracked.child?.exitCode === null) return tracked;
  }
  return null;
}

/** What is using the chat's guest right now, or null when nothing is. */
function guestBusyReason(chatId) {
  if (inflightBootByChat.has(chatId)) return "boot";
  if (activeVerifyChatKeys.has(safeChatKey(chatId))) return "verify";
  if (activePreviewSocketCount(chatId) > 0) return "socket";
  if (liveTrackedRuntimeForChat(chatId)) return "runtime";
  return null;
}

function guestLastActivityMs(chatId, record) {
  return Math.max(
    HOST_STARTED_AT_MS,
    guestActivityByChat.get(chatId) ?? 0,
    Date.parse(record?.lastStartedAt ?? "") || 0,
    Date.parse(record?.createdAt ?? "") || 0,
  );
}

async function sweepIdleGuestMachines(nowMs = Date.now()) {
  const destroyed = [];
  if (!isMachineRuntime()) return { destroyed };
  const windowMs = machineIsolationConfig().idleDestroyMs;
  if (!(windowMs > 0)) return { destroyed };
  const records = listProjectMachineRecords();
  const known = new Set(records.map((record) => record.chatId));
  for (const chatId of guestActivityByChat.keys()) {
    if (!known.has(chatId)) guestActivityByChat.delete(chatId);
  }
  for (const record of records) {
    const { chatId } = record;
    const busy = guestBusyReason(chatId);
    if (busy) {
      // A live dev process counts from its last proxied request (the runtime
      // idle reaper stops it first); a boot, verify or open socket is
      // activity now.
      const tracked = busy === "runtime" ? liveTrackedRuntimeForChat(chatId) : null;
      noteGuestActivity(chatId, Number.isFinite(tracked?.lastActivityAt) ? tracked.lastActivityAt : nowMs);
      continue;
    }
    if (nowMs - guestLastActivityMs(chatId, record) < windowMs) continue;
    let removed = false;
    try {
      removed = await destroyProjectMachine(chatId, {
        // Re-checked under the machine lock: a boot or verify that started
        // since the snapshot keeps the guest.
        shouldDestroy: (current) =>
          guestBusyReason(chatId) === null && nowMs - guestLastActivityMs(chatId, current) >= windowMs,
      });
    } catch {
      removed = false;
    }
    if (!removed) continue;
    guestActivityByChat.delete(chatId);
    destroyed.push({ chatId, machineId: record.machineId });
    const session = findSessionByChatId(readStoreSync(), chatId);
    if (session?.previewSessionId) {
      await appendRuntimeLog(
        session.previewSessionId,
        `Guest machine ${record.machineId} destroyed after ${Math.round(windowMs / 60000)} min without activity; the next visit creates a new one.`,
      ).catch(() => {});
    }
  }
  return { destroyed };
}

async function destroyProjectMachineForChat(chatId) {
  guestActivityByChat.delete(chatId);
  try {
    return await destroyProjectMachine(chatId);
  } catch {
    return false;
  }
}

module.exports = {
  LIVE_WORKSPACE,
  REMOTE_POLL_INTERVAL_MS,
  createRemoteDevChild,
  destroyProjectMachineForChat,
  guestInstallLogLine,
  installInGuest,
  isMachineRuntime,
  noteGuestActivity,
  patchWorkspaceInMachine,
  prepareGuestFiles,
  startRemoteDevServer,
  sweepIdleGuestMachines,
  syncAndInstallInMachine,
};
